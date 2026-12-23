package com.claimshield.model;

import jakarta.persistence.*;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Positive;
import java.time.Instant;

@Entity
@Table(name = "claims")
public class ClaimRecord {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(unique = true, nullable = false)
    private String claimNumber;

    @NotBlank
    private String policyNumber;

    @NotBlank
    private String providerType;

    @NotBlank
    private String providerSpecialty;

    @NotBlank
    private String serviceType;

    private String admissionType = "Elective";
    private String diagnosisCode;
    private String procedureCode;

    @Positive
    private double billedAmount;

    private int numProcedures = 1;
    private double distanceMiles = 0.0;
    private int lengthOfStayDays = 0;
    private boolean submittedLate = false;
    private boolean duplicateFlag = false;

    private int riskScore;
    private String riskLevel;
    private double mlProbability;
    private String status = "Submitted";
    private String recommendation;
    private Instant createdAt = Instant.now();

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public String getClaimNumber() { return claimNumber; }
    public void setClaimNumber(String claimNumber) { this.claimNumber = claimNumber; }
    public String getPolicyNumber() { return policyNumber; }
    public void setPolicyNumber(String policyNumber) { this.policyNumber = policyNumber; }
    public String getProviderType() { return providerType; }
    public void setProviderType(String providerType) { this.providerType = providerType; }
    public String getProviderSpecialty() { return providerSpecialty; }
    public void setProviderSpecialty(String providerSpecialty) { this.providerSpecialty = providerSpecialty; }
    public String getServiceType() { return serviceType; }
    public void setServiceType(String serviceType) { this.serviceType = serviceType; }
    public String getAdmissionType() { return admissionType; }
    public void setAdmissionType(String admissionType) { this.admissionType = admissionType; }
    public String getDiagnosisCode() { return diagnosisCode; }
    public void setDiagnosisCode(String diagnosisCode) { this.diagnosisCode = diagnosisCode; }
    public String getProcedureCode() { return procedureCode; }
    public void setProcedureCode(String procedureCode) { this.procedureCode = procedureCode; }
    public double getBilledAmount() { return billedAmount; }
    public void setBilledAmount(double billedAmount) { this.billedAmount = billedAmount; }
    public int getNumProcedures() { return numProcedures; }
    public void setNumProcedures(int numProcedures) { this.numProcedures = numProcedures; }
    public double getDistanceMiles() { return distanceMiles; }
    public void setDistanceMiles(double distanceMiles) { this.distanceMiles = distanceMiles; }
    public int getLengthOfStayDays() { return lengthOfStayDays; }
    public void setLengthOfStayDays(int lengthOfStayDays) { this.lengthOfStayDays = lengthOfStayDays; }
    public boolean isSubmittedLate() { return submittedLate; }
    public void setSubmittedLate(boolean submittedLate) { this.submittedLate = submittedLate; }
    public boolean isDuplicateFlag() { return duplicateFlag; }
    public void setDuplicateFlag(boolean duplicateFlag) { this.duplicateFlag = duplicateFlag; }
    public int getRiskScore() { return riskScore; }
    public void setRiskScore(int riskScore) { this.riskScore = riskScore; }
    public String getRiskLevel() { return riskLevel; }
    public void setRiskLevel(String riskLevel) { this.riskLevel = riskLevel; }
    public double getMlProbability() { return mlProbability; }
    public void setMlProbability(double mlProbability) { this.mlProbability = mlProbability; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public String getRecommendation() { return recommendation; }
    public void setRecommendation(String recommendation) { this.recommendation = recommendation; }
    public Instant getCreatedAt() { return createdAt; }
    public void setCreatedAt(Instant createdAt) { this.createdAt = createdAt; }
}
